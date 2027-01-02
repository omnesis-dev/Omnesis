// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isDeepStrictEqual } from "node:util";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Database from "better-sqlite3";
import { captureOwnerOrientation } from "@omnesis/gateway/src/brain/knowledge/owner-orientation.js";
import { ownerLifeOverview } from "@omnesis/gateway/src/brain/knowledge/orientation-root.js";
import { ownerRouteLookup } from "@omnesis/gateway/src/brain/knowledge/page-directory.js";
import { replay, type Observation } from "./replay.mjs";
import { replayPressure, type Reading } from "./pressure-replay.mjs";
import { measure } from "./score.mjs";
import { pressureCase } from "./pressure.mjs";
import { passivePlan, type Arm, type Pair } from "./passive-plan.mjs";
import { gradePassive } from "./passive-score.mjs";
import { lifeRoot } from "./matched-overview.mjs";
import { choices, credit } from "./omission-choice.mjs";

type View = Observation["capture"];
type Request = Observation["request"];
type Outcome = { hits: number; wanted: number; directory: string; root: string; valid: boolean };
type Form = ReturnType<typeof choices>;
function enumerate(
  now: number,
  form: Form,
  grade: (mask: number, r: ReturnType<Form["render"]>) => Outcome,
) {
  const costs = Array.from({ length: form.full + 1 }, (_, mask) => {
    const rendered = form.render(mask);
    const { hits, wanted, directory, root, valid } = grade(mask, rendered);
    if (!valid) throw Error("Unfaithful subset");
    const bytes = Buffer.byteLength(rendered.text + directory);
    return {
      mask,
      hits,
      wanted,
      bytes,
      root: Buffer.byteLength(root),
      extra: Buffer.byteLength(rendered.text),
      directory: Buffer.byteLength(directory),
      rows: rendered.rows.length,
      hints: rendered.hints,
    };
  });
  const original = costs[form.full]!;
  if (
    costs.some(
      (c) => c.hits > original.hits || c.wanted !== original.wanted || c.root !== original.root,
    )
  )
    throw Error("Non-monotone removal");
  const shares = credit(costs.map((c) => c.hits / Math.max(c.wanted, 1)));
  return { now, features: form.features, shares, original, costs };
}
export type Scene = ReturnType<typeof enumerate>;

// Use the saved revision's document IDs, not IDs from a second
// ingestion. Check that the exact opening survives a full round trip.
function native(
  db: Database.Database,
  request: Request,
  score: (v: View) => { hits: number; wanted: number; valid: boolean },
) {
  const view = captureOwnerOrientation(db, request);
  const { canOpen, otherPages } = ownerRouteLookup(db, () => {});
  const { text: root, linked } = ownerLifeOverview(
    db,
    request.now,
    request.rootMaxChars,
    () => {},
    canOpen,
    request.query,
  );
  const form = choices(view.text.slice(view.overview.length), request.query);
  return enumerate(request.now, form, (mask, { text }) => {
    const today = view.briefs.today.filter((_, i) => mask & (1 << i));
    const week = view.briefs.week.filter((_, i) => mask & (1 << (i + form.cut)));
    const { text: directory, refs: directoryRefs } = otherPages(linked, {
      query: request.query,
      displayed: [...today, ...week],
    });
    const overview = root + directory;
    const capture = { overview, directoryRefs, text: overview + text, briefs: { today, week } };
    if (
      mask === form.full &&
      (capture.text !== view.text ||
        !isDeepStrictEqual(capture.briefs, view.briefs) ||
        !isDeepStrictEqual(directoryRefs, view.directoryRefs))
    )
      throw Error("Unpaired native context");
    return { ...score(capture), directory, root };
  });
}

function matched(p: Pair, arm: Arm) {
  const original = p[arm];
  if (original.invalid) throw Error("Invalid passive source");
  const form = choices(original.extra, arm === "blank" ? "" : p.question);
  const root = lifeRoot(p.overview);
  const directory = p.overview.slice(root.length);
  const ids = (rows: string[][]) =>
    rows.flatMap((row) => {
      const refs = row.slice(3);
      const owner = refs.find((v) => /^(?:loop|wiki):/.test(v));
      return owner ? [owner] : refs;
    });
  const full = ids(form.render(form.full).rows);
  if (
    new Set(full).size !== full.length ||
    !isDeepStrictEqual(full.toSorted(), original.proof.map((v) => v.cite).toSorted())
  )
    throw Error("Ambiguous citation in passive controls");
  return enumerate(p.now, form, (_mask, { rows, text }) => {
    const eligible = new Set(ids(rows));
    const proof = original.proof.filter((e) => eligible.has(e.cite));
    const scored = gradePassive({ ...p, [arm]: { ...original, extra: text, proof } }, arm);
    return { root, directory, hits: scored.available, wanted: scored.wanted, valid: true };
  });
}

export function scenes() {
  const dir = mkdtempSync(join(tmpdir(), "awareness-omission-"));
  try {
    const file = (at: number) => join(dir, at + ".db");
    const save = (at: number, b: Buffer) => writeFileSync(file(at), b, { flag: "wx", mode: 0o600 });
    const base = replay(save),
      later = replayPressure(save);
    const inspect = (
      sample: Observation | Reading,
      request: Request,
      score: (view: View) => { hits: number; wanted: number; valid: boolean },
    ) => {
      const db = new Database(file(request.now), { readonly: true });
      try {
        if (
          sample.request.query ||
          !isDeepStrictEqual(captureOwnerOrientation(db, sample.request), sample.capture)
        )
          throw Error("Changed blank snapshot");
        return native(db, request, score);
      } finally {
        db.close();
      }
    };
    const early = replay().map(({ id, request }) => {
      const sample = base.find((o) => o.id === id)!;
      return inspect(sample, request, (capture) => {
        const s = measure({ ...sample, request, capture });
        return {
          hits: s.priorityHits,
          wanted: s.required,
          valid: s.issues.length === 0 && !s.overBudget && s.faithful === s.emitted,
        };
      });
    });
    const late = replayPressure().map(({ id, request }) => {
      const sample = later.find((o) => o.id === id)!;
      return inspect(sample, request, (capture) => {
        const s = pressureCase({ ...sample, request, capture });
        return {
          hits: s.hits,
          wanted: s.wanted,
          valid: s.issues.length === 0 && !s.overflow && s.faithful === s.rendered,
        };
      });
    });
    const pairs = passivePlan();
    const blank = pairs.map((p) => matched(p, "blank"));
    const direct = pairs.map((p) => matched(p, "direct"));
    const laterViews = (_: Scene, i: number) => pairs[i]!.series === "crowded";
    return {
      early,
      late,
      blankLate: blank.filter(laterViews),
      directLate: direct.filter(laterViews),
      blank,
      direct,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
