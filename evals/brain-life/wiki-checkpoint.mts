// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { z } from "zod";
import { model, parseTurn } from "./luna.mjs";
import { editorBatch } from "./wiki-editor.mjs";
import { supplementBatch } from "./wiki-supplement.mjs";
import { recordTurnSuccess, turnReservation, verifyTurnSuccess } from "./turn-receipt.mjs";
import { transferCorpus, transferDates } from "./wiki-transfer.mjs";
import {
  dates,
  start,
  snapshot,
  apply,
  applyPaired,
  expandAnchored,
  packet,
  deltaContext,
  author,
  changeSchema as originalSchema,
  reviewSchema,
  separateReview,
  type Library,
  type Snapshot,
} from "./wiki-state.mjs";
import { windows, scopeWindow, applyWindow, missedContributions } from "./wiki-windows.mjs";
import { callerOwns, modeLacks } from "./private-stat.mjs";

const variants = z.enum([
  "full",
  "compact",
  "audit",
  "delta",
  "review",
  "distill",
  "clauses",
  "paired",
  "anchored",
  "successor",
  "windows",
  "recover",
  "premises",
  "transfer",
]);
type Variant = z.infer<typeof variants>;
export type PairedCheckpoint = ReturnType<typeof applyPaired> & {
  view: Snapshot;
  selected: ReadonlySet<string>;
};
type Request = {
  mode: "dry" | "live" | "rescore";
  part: number;
  invoke: (dir: string, prompt: string) => void;
  preflight?: (meta: unknown) => void;
  report: (info: unknown) => void;
};
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// A label can be reassigned even if it does not appear in this particular
// window. Bind every visible record and its source identity to this cutoff.
export const snapshotDigest = (base: Snapshot, previous: string) =>
  digest([
    previous,
    base.asOf,
    [...base.records],
    [...base.incoming],
    base.routes,
    base.claims,
    base.counter,
  ]);

function directory(path: string, create = false) {
  if (create) mkdirSync(path, { recursive: true, mode: 0o700 });
  const stat = lstatSync(path);
  if (!stat.isDirectory() || !callerOwns(stat) || !modeLacks(stat, 0o077))
    throw Error("Invalid writer directory");
  return path;
}

function contents(path: string) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || !callerOwns(stat) || stat.size > 32 * 1024 * 1024)
    throw Error("Invalid writer artifact");
  return readFileSync(path, "utf8");
}
const read = (dir: string, name: string): unknown =>
  JSON.parse(contents(join(dir, name + ".json")));
const save = (dir: string, name: string, data: unknown) =>
  writeFileSync(join(dir, name + ".json"), JSON.stringify(data, null, 2) + "\n", {
    mode: 0o600,
    flag: "wx",
  });
const exists = (dir: string, name: string) =>
  !!lstatSync(join(dir, name + ".json"), { throwIfNoEntry: false });

function verify(dir: string, name: string, expected: unknown) {
  if (digest(read(dir, name)) !== digest(expected)) throw Error("Stale writer " + name);
}

function plan(
  step: number,
  variant: Variant,
  base: Snapshot,
  prior: Library,
  groups: string[][],
  n: number,
  libraryBefore: Library,
  previous: string,
  inspect?: PairedCheckpoint[],
) {
  const repair = variant === "recover" && n === 1;
  const grouped = variant === "windows" || repair;
  const policy = grouped
    ? "successor"
    : variant === "transfer" || variant === "recover" || variant === "premises"
      ? "paired"
      : variant;
  const section = grouped ? scopeWindow(base, libraryBefore, groups[n]!) : undefined;
  const view = section?.view ?? base;
  const focus = section?.focus ?? view;
  const reviewed = ["review", "distill", "clauses", "paired", "successor", "anchored"].includes(
    policy,
  );
  const delta =
    section?.delta ?? (variant === "delta" || reviewed ? deltaContext(view) : undefined);
  const schema = reviewed
    ? reviewSchema(focus, delta!.selected, variant === "premises" ? variant : policy)
    : originalSchema;
  const input = {
    ...packet(focus, delta?.selected),
    ...(section ? { otherTitles: section.directory, recheck: section.recheck } : {}),
    ...(delta ? { compareSources: delta.compareSources } : {}),
  };
  const prompt =
    (repair
      ? "Review an evidence gap. The first edit marked these arrivals useful but kept no supporting claim for them, or an earlier claim lost a source. Decide independently which concrete detail would change an answer. It may already be covered or not worth keeping. Never add a citation just for coverage. Check that any current account remains true. Bind only clauses you can support to each original. Leave all other details intact.\n"
      : "") +
    (section
      ? "This is one small work group at this cutoff. Arrivals marked recheck are surviving originals from a withdrawn group. Reread these from scratch. OtherTitles lists further pages whose claims cannot be changed in this step. Use short standalone claims. Resolve one change at a time, including its outcome, rationale, effective date, affected people and remaining limitations when known. Preserve independently useful details when replacing a claim. Do not delete a prior statement just because a later event is more prominent.\n"
      : "") +
    author(input, variant === "premises" ? variant : policy);
  if (prompt.length > 350000) throw Error("Input budget exceeded");
  // Keep the exact earlier fingerprint for replay of sealed legacy attempts.
  const fingerprint = digest([
    model,
    variant,
    schema,
    prompt,
    prior,
    ...(grouped ? [n, groups, libraryBefore] : []),
  ]);
  const legacy = {
    model,
    variant,
    step,
    asOf: view.asOf,
    fingerprint,
    promptChars: prompt.length,
    records: input.originals.length,
    priorClaims: view.claims.length,
    ...(grouped ? { part: n + 1, parts: groups.length } : variant === "recover" ? { part: 1 } : {}),
  };
  const meta = { ...legacy, checkpoint: digest([previous, fingerprint]) };
  function evaluate(raw: unknown) {
    if (section) return applyWindow(section, raw);
    if (["paired", "successor", "anchored"].includes(policy)) {
      const { selected } = delta!;
      const edits = policy === "anchored" ? expandAnchored(view, selected, raw) : raw;
      const result = applyPaired(view, edits, selected, policy === "successor");
      inspect?.push({ view, selected, ...result });
      return result;
    }
    const { review, changes } = reviewed
      ? separateReview(view, raw)
      : { review: undefined, changes: raw };
    return { review, ...apply(view, changes, delta?.selected) };
  }
  return { meta, legacy, schema, prompt, evaluate };
}

function editorPlan(
  step: number,
  base: Snapshot,
  written: Library,
  prior: Library,
  parents: Record<string, string>,
  source: ReturnType<typeof frozenSource>,
  frozen: string,
  previous: string,
  recovery?: PairedCheckpoint,
) {
  const { schema, prompt, evaluate, checked, records } = recovery
    ? supplementBatch(base, written, prior, parents, recovery.rejectedEdits)
    : editorBatch(base, written, prior, parents);
  const variant = recovery ? "supplement" : "editor";
  const fingerprint = digest([model, variant, source, frozen, schema, prompt, prior, parents]);
  const meta = {
    model,
    variant,
    step,
    asOf: base.asOf,
    fingerprint,
    promptChars: prompt.length,
    records,
    priorClaims: prior.claims.length,
    checked,
    skip: !checked,
    writer: source.variant,
    checkpoint: digest([previous, fingerprint]),
  };
  return { meta, schema, prompt, evaluate };
}

function capture(
  dir: string,
  task: ReturnType<typeof plan> | ReturnType<typeof editorPlan>,
  request?: Request,
) {
  const { meta, schema, prompt, evaluate } = task;
  const legacy = "legacy" in task ? task.legacy : undefined;
  const skip = "skip" in meta && meta.skip;
  if (request?.mode === "dry") {
    const files = readdirSync(dir);
    if (!files.length) save(dir, "response-schema", schema);
    else if (files.length === 1 && files[0] === "response-schema.json")
      verify(dir, "response-schema", schema);
    else throw Error("Writer part already prepared");
    save(dir, "dry", meta);
    request.preflight?.(meta);
    return;
  }
  // Old attempts can only be replayed. New paid calls always require the
  // cutoff digest. Only a fresh, empty preflight can reserve an attempt.
  if (request?.mode === "live") {
    verify(dir, "dry", meta);
    verify(dir, "response-schema", schema);
    if (readdirSync(dir).some((file) => !["response-schema.json", "dry.json"].includes(file)))
      throw Error("Writer part already reserved or contains stale output");
    request.preflight?.(meta);
    save(dir, "attempt", skip ? meta : turnReservation(meta));
    if (skip) save(dir, "answer", {});
    else {
      request.invoke(dir, prompt);
      recordTurnSuccess(dir, meta);
    }
    return;
  }
  const old = legacy !== undefined && digest(read(dir, "dry")) === digest(legacy);
  const expected = old ? legacy : meta;
  verify(dir, "dry", expected);
  verify(dir, "response-schema", schema);
  request?.preflight?.(expected);
  const answer = read(dir, "answer");
  const usage: unknown[] = [];
  if (skip) {
    if (digest(answer) !== digest({}) || readdirSync(dir).includes("events.jsonl"))
      throw Error("Mismatched empty editor step");
  } else {
    const events = contents(join(dir, "events.jsonl")).trim();
    const { text } = parseTurn(events);
    if (digest(JSON.parse(text)) !== digest(answer)) throw Error("Mismatched writer answer");
    // Preserve the native usage object, including additional provider fields.
    usage.push(JSON.parse(events.split("\n").at(-1)!).usage);
  }
  verifyTurnSuccess(dir, expected, "writer", skip);
  const { stats, library, review } = evaluate(answer);
  const result = {
    ...expected,
    stats,
    library,
    usage,
    review,
    ...(old ? {} : { answerDigest: digest(answer) }),
  };
  if (request && !exists(dir, "result")) save(dir, "result", result);
  else verify(dir, "result", result);
  return result;
}

type Result = NonNullable<ReturnType<typeof capture>>;
function summary(step: number, base: Snapshot, list: Result[], variant: Variant) {
  const { stats, library } = list.at(-1)!;
  const sum = (key: "added" | "removed" | "rejected" | "deferred" | "arrivals") =>
    list.reduce((a, row) => a + row.stats[key], 0);
  return {
    model,
    variant,
    step,
    asOf: base.asOf,
    parts: list.map((r) => r.fingerprint),
    stats: {
      ...stats,
      arrivals: base.incoming.size,
      routed: Object.keys(base.routes).length,
      added: sum("added"),
      removed: sum("removed"),
      rejected: sum("rejected"),
      deferred: sum("deferred"),
      rechecked: sum("arrivals") - base.incoming.size,
    },
    library,
    usage: list.flatMap((r) => r.usage),
    review: Object.assign({}, ...list.map((r) => r.review)),
  };
}

// One forward pass for both resume and consumers. Never seed a prompt from
// a saved library. Reconstruct it from the validated prior answers instead.
function replay(
  root: string,
  through: number,
  variant: Variant,
  request?: Request,
  inspect?: PairedCheckpoint[],
  publish?: (step: number, base: Snapshot, library: Library, chain: string) => void,
) {
  let prior = start,
    previous = digest(start);
  const history: Library[] = [];
  for (let step = 1; step <= through; step++) {
    const active = step === through ? request : undefined;
    const base =
      variant === "transfer"
        ? snapshot(prior, transferDates[step - 1]!, transferCorpus)
        : snapshot(prior, dates[step - 1]!);
    const recover = variant === "recover";
    const grouped = variant === "windows" || recover;
    const groups = recover ? [[...base.incoming], []] : grouped ? windows(base, prior) : [];
    let count = grouped ? groups.length : 1;
    if (!count || (active && active.part > count)) throw Error("Writer part is out of range");
    const day = directory(join(root, String(step)), active?.mode === "dry");
    const complete = exists(day, "result");
    if (complete && active && active.mode !== "rescore")
      throw Error("Writer day already completed");
    let limit = active && !complete ? active.part : count;
    const files = readdirSync(day);
    if (
      (grouped && (exists(day, "dry") || exists(day, "attempt"))) ||
      files.some(
        (f) =>
          f.startsWith("part") &&
          (!grouped ||
            !/^part[1-9]\d*$/.test(f) ||
            Number(f.slice(4)) > (active?.mode === "rescore" ? count : limit)),
      )
    )
      throw Error("Incompatible writer parts");
    let library: Library = { asOf: base.asOf, counter: base.counter, claims: base.claims };
    let chain = snapshotDigest(base, previous);
    const list: Result[] = [];
    for (let n = 0; n < limit; n++) {
      const action = active?.part === n + 1 ? active : undefined;
      const dir = grouped ? directory(join(day, "part" + (n + 1)), action?.mode === "dry") : day;
      if (complete && !exists(dir, "result")) throw Error("Missing completed writer part");
      let task = plan(step, variant, base, prior, groups, n, library, chain, inspect);
      // Early review runs had a single route per page. Later routers can
      // return several claims for a page. Accept the original projection
      // only on replay, with its exact preflight including the prompt hash.
      if (
        variant === "review" &&
        (!action || action.mode === "rescore") &&
        Object.values(base.routes).some((titles) => new Set(titles).size < titles.length)
      ) {
        const routes = Object.fromEntries(
          Object.entries(base.routes).map(([id, titles]) => [id, [...new Set(titles)]]),
        );
        const early = plan(step, variant, { ...base, routes }, prior, groups, n, library, chain);
        if (digest(read(dir, "dry")) === digest(early.legacy)) task = early;
      }
      const result = capture(dir, task, action);
      if (!result) return history;
      list.push(result);
      chain = digest([chain, result]);
      library = result.library;
      if (recover && n === 0) {
        groups[1] = missedContributions(base, prior, library, result.review!);
        if (!groups[1].length) {
          if (files.includes("part2") || (active && active.part > 1))
            throw Error("No recovery due");
          count = limit = 1;
        }
      }
    }
    if (limit === count) {
      if (grouped) {
        const record = {
          ...summary(step, base, list, variant),
          ...(list.some((row) => row.answerDigest) ? { checkpoint: chain } : {}),
        };
        if (active && !complete) save(day, "result", record);
        else verify(day, "result", record);
      }
      history.push(library);
      prior = library;
      previous = chain;
      publish?.(step, base, library, chain);
    }
    if (active) {
      const { stats, usage } = list[active.part - 1]!;
      active.report({ stats, usage });
    }
  }
  return history;
}

// The pointer stays in private scratch. Source and editor directories must
// be disjoint so even an interrupted preflight cannot modify the author.
function frozenSource(root: string, path: string) {
  if (
    !isAbsolute(path) ||
    path !== realpathSync(path) ||
    root === path ||
    root.startsWith(path + sep) ||
    path.startsWith(root + sep)
  )
    throw Error("Expected a separate canonical frozen writer");
  const day = directory(join(directory(path), "1"));
  const { variant } = z
    .object({ variant: z.enum(["paired", "anchored"]) })
    .parse(read(day, "result"));
  return { root: path, variant };
}

function editedHistory(
  root: string,
  through: number,
  request?: Request,
  expected?: ReturnType<typeof frozenSource>,
  supplement = false,
) {
  const pointer = "editor-source";
  const inspected: PairedCheckpoint[] | undefined = supplement ? [] : undefined;
  const path = expected?.root ?? z.object({ root: z.string() }).parse(read(root, pointer)).root;
  const source = frozenSource(root, path);
  if (expected && digest(expected) !== digest(source)) throw Error("Changed frozen writer");
  verify(root, pointer, source);
  let prior = start,
    parents: Record<string, string> = {},
    previous = digest(start);
  const history: Library[] = [];
  // The callback runs after the current frozen receipt has been verified
  // and before even opening the next snapshot. Never seed from saved pages.
  replay(
    source.root,
    through,
    source.variant,
    undefined,
    inspected,
    (step, base, written, frozen) => {
      const action = step === through ? request : undefined;
      const dir = directory(join(root, String(step)), action?.mode === "dry");
      if (inspected && inspected.length !== step)
        throw Error("Incomplete frozen writer inspection");
      const task = editorPlan(
        step,
        base,
        written,
        prior,
        parents,
        source,
        frozen,
        previous,
        inspected?.[step - 1],
      );
      const result = capture(dir, task, action);
      if (!result) return;
      history.push(result.library);
      prior = result.library;
      parents = result.review!;
      previous = digest([task.meta.checkpoint, result]);
      action?.report({ stats: result.stats, usage: result.usage });
    },
  );
  return history;
}

function runEditor(args: readonly string[], invoke: Request["invoke"], report: Request["report"]) {
  const [mode, path, n, , writer] = args;
  if (
    (mode !== "dry" && mode !== "live" && mode !== "rescore") ||
    !path ||
    !isAbsolute(path) ||
    !/^[1-9]\d*$/.test(n) ||
    Number(n) > dates.length ||
    !writer ||
    !isAbsolute(writer) ||
    args.length !== 5
  )
    throw Error(
      "Use dry|live|rescore /absolute/output step editor|supplement /absolute/frozen-writer",
    );
  const root = resolve(path),
    step = Number(n);
  const source = frozenSource(root, resolve(writer));
  if (realpathSync(dirname(root)) !== dirname(root))
    throw Error("Expected a canonical editor directory");
  directory(root, mode === "dry");
  if (mode === "dry" && step === 1 && !readdirSync(root).length)
    save(root, "editor-source", source);
  const request = { part: 1, invoke, report };
  const supplement = args[3] === "supplement";
  editedHistory(root, step, { mode, ...request, preflight: report }, source, supplement);
  if (mode === "live")
    editedHistory(root, step, { mode: "rescore", ...request }, source, supplement);
}

export function verifiedHistory(root: string, through = dates.length, variant?: string): Library[] {
  const max = variant === "transfer" ? transferDates.length : dates.length;
  if (!isAbsolute(root) || !Number.isInteger(through) || through < 0 || through > max)
    throw Error("Invalid writer history");
  if (!through) return [];
  root = directory(resolve(root));
  const chosen =
    variant ??
    z.object({ variant: z.string() }).parse(read(directory(join(root, "1")), "result")).variant;
  if (chosen === "editor" || chosen === "supplement")
    return editedHistory(root, through, undefined, undefined, chosen === "supplement");
  if (!variant && chosen === "transfer")
    throw Error("Use the transfer clock for transfer artifacts");
  return replay(root, through, variants.parse(chosen));
}

/** Keep inspection data out of writer inputs and persisted checkpoints.
 * Return it only after the entire chain has passed ordinary replay. */
export function inspectWriter(root: string, variant: "paired" | "anchored" | "transfer") {
  if (!isAbsolute(root)) throw Error("Expected an absolute writer path");
  const steps: PairedCheckpoint[] = [];
  const through = variant === "transfer" ? transferDates.length : dates.length;
  replay(directory(resolve(root)), through, variant, undefined, steps);
  if (steps.length !== through) throw Error("Incomplete inspection");
  return steps;
}

export function runWriter(
  args: readonly string[],
  invoke: Request["invoke"],
  report: Request["report"] = () => {},
) {
  if (args[3] === "editor" || args[3] === "supplement") return runEditor(args, invoke, report);
  const [mode, path, step, variant = "full", part = "1"] = args;
  const max = variant === "transfer" ? transferDates.length : dates.length;
  if (
    (mode !== "dry" && mode !== "live" && mode !== "rescore") ||
    !path ||
    !isAbsolute(path) ||
    !/^[1-9]\d*$/.test(step) ||
    Number(step) > max ||
    !/^[1-9]\d*$/.test(part) ||
    args.length > (variant === "windows" || variant === "recover" ? 5 : 4)
  )
    throw Error(
      "Use dry|live|rescore /absolute/output 1.." +
        max +
        " " +
        variants.options.join("|") +
        " [part]",
    );
  const chosen = variants.parse(variant);
  const root = directory(resolve(path), mode === "dry");
  const request = { part: Number(part), invoke, report };
  replay(root, Number(step), chosen, { mode, ...request, preflight: report });
  // Inference is slow. Re-check the entire prefix before publishing, just
  // as after an interruption, without a second opportunity to invoke.
  if (mode === "live") replay(root, Number(step), chosen, { mode: "rescore", ...request });
}
