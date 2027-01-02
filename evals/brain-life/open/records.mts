// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { hash, usage } from "./draft-meter.mjs";
import { replayDrafts } from "./draft-log.mjs";
import type { Policy } from "./draft.mjs";
export { hash, usage } from "./draft-meter.mjs";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { MODEL } from "../dialogue-protocol.mjs";
import { callerOwns, modeLacks } from "../private-stat.mjs";
import type { Snapshot } from "./snapshot.mjs";

const id = z.string().min(1).max(256);
const instant = z.iso.datetime();
const row = z.strictObject({
  id,
  title: z.string().trim().min(1).max(500),
  body: z.string().min(1).max(100_000),
  at: instant,
  channel: z.enum(["mail", "message", "note", "event"]).optional(),
});
const episodesSchema = z
  .array(
    z.strictObject({
      at: instant,
      receivedAt: instant.optional(),
      upsert: z.array(row).max(200),
      remove: z.array(id).max(200).optional(),
      maxRuns: z.number().int().positive().max(100).optional(),
    }),
  )
  .min(1)
  .max(100);
export type Episode = z.infer<typeof episodesSchema>[number];
export type Options = { root: string; maxCalls: number; policy?: Policy } & (
  { mode: "dry"; guard?: never } | { mode: "live"; guard: string }
);

const lead = 10 * 60_000;
export const ROUTINE_MINUTES = 8;

// The clock must move beyond the cadence of joint selection after the
// source pass. Keep the observation instant fixed across protocols.
export function stagedEpisodes(rows: readonly Episode[]) {
  return checkedEpisodes(
    rows.map((row) => ({
      ...row,
      receivedAt: new Date(Date.parse(row.at) - lead).toISOString(),
    })),
  );
}

export function reviewTimes(row: Episode) {
  const at = Date.parse(row.at);
  if (!row.receivedAt) return [at];
  const receipt = Date.parse(row.receivedAt);
  return [receipt, receipt + ROUTINE_MINUTES * 60_000, at];
}

export function checkedEpisodes(raw: unknown) {
  const episodes = episodesSchema.parse(raw);
  let last = -Infinity;
  const known = new Map<string, z.infer<typeof row>>();
  const removed = new Set<string>();
  for (const e of episodes) {
    const at = Date.parse(e.at);
    const receipt = Date.parse(e.receivedAt ?? e.at);
    if (
      receipt <= last ||
      !!e.receivedAt !== !!episodes[0]?.receivedAt ||
      (e.receivedAt && at - receipt !== lead)
    )
      throw Error("Episode clock must advance through every scheduled stage");
    last = at;
    const changes = [...e.upsert.map((r) => r.id), ...(e.remove ?? [])];
    if (new Set(changes).size !== changes.length) throw Error("Ambiguous changes");
    for (const r of e.upsert) {
      const prior = known.get(r.id);
      if (
        removed.has(r.id) ||
        Date.parse(r.at) > receipt ||
        (prior &&
          (Date.parse(r.at) < Date.parse(prior.at) ||
            (prior.channel ?? "mail") !== (r.channel ?? "mail")))
      )
        throw Error("Invalid publication or revision");
      known.set(r.id, r);
    }
    for (const key of e.remove ?? []) {
      if (!known.has(key) || removed.has(key)) throw Error("Unknown withdrawal");
      removed.add(key);
    }
  }
  return episodes;
}

const count = z.number().int().nonnegative();
const positive = z.number().int().positive();
const header = z
  .strictObject({
    format: z.enum(["open-v1", "open-v2"]),
    catalog: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    mode: z.enum(["dry", "live"]),
    model: z.enum([MODEL, "scripted"]),
    policy: z.enum(["full", "delta", "commitments"]).optional(),
    maxCalls: positive.max(1000),
    episodes: z.string(),
    implementation: z.string(),
  })
  .refine((v) => (v.mode === "live" && v.format === "open-v2") === (v.catalog !== undefined));
const admission = z
  .strictObject({
    number: positive,
    episode: count,
    runId: id,
    round: positive.max(60),
    requestHash: id,
    inputHash: id,
    promptBytes: positive,
    systemBytes: positive.optional(),
    toolBytes: positive.optional(),
    historyBytes: positive.optional(),
    menu: z.array(id).optional(),
    definitionBytes: z.array(positive).min(1).optional(),
    guardExit: z.literal(0).nullable(),
    guardMs: count,
  })
  .refine(
    ({ menu, toolBytes, definitionBytes: sizes }) =>
      sizes === undefined ||
      (menu?.length === sizes.length &&
        new Set(menu).size === menu.length &&
        // Each entry adds a comma except the last. Include the two brackets.
        toolBytes === sizes.reduce((sum, n) => sum + n + 1, 1)),
    "Inconsistent tool definition sizes",
  );
const completion = z.strictObject({
  reservationHash: id,
  ms: count,
  usage,
  responseHash: id,
  tool: id.nullable(),
  closing: z.string().max(2048).optional(),
});
export type Admission = z.infer<typeof admission>;
export type Completion = z.infer<typeof completion>;
export type Turn = Admission & Completion;

// One exclusive run directory, one immutable record before each model launch.
// A crash, rejection, unknown spend or missing terminal seal makes it unscorable.
// No resume or retry path opens an existing directory, even if it looks empty.
export function reserveCapture(
  options: Options,
  episodes: Episode[],
  implementation: string,
  catalog?: string,
) {
  const { root, mode, maxCalls } = options;
  if (!isAbsolute(root) || resolve(root) !== root || realpathSync(dirname(root)) !== dirname(root))
    throw Error("Use a new absolute output directory");
  const config = header.parse({
    format: "open-v2",
    ...(catalog !== undefined ? { catalog } : {}),
    mode,
    model: mode === "live" ? MODEL : "scripted",
    ...(options.policy ? { policy: options.policy } : {}),
    maxCalls,
    episodes: hash(checkedEpisodes(episodes)),
    implementation,
  });
  mkdirSync(root, { mode: 0o700 });
  const refusals: Array<{ number: number; tool: string; code: string }> = [];
  const ledger = new Map<string, string>();
  const put = (name: string, data: unknown) => {
    const encoded = JSON.stringify(data);
    writeFileSync(join(root, name), encoded, { flag: "wx", mode: 0o600, flush: true });
    ledger.set(name, hash(encoded));
  };
  put("run", config);
  return {
    startDraft: (n: number, value: unknown) => put("draft-start-" + n, value),
    finishDraft: (n: number, value: unknown) => put("draft-finish-" + n, value),
    start: (value: Admission) => {
      const record = admission.parse(value);
      put("start-" + record.number, record);
      return hash(record);
    },
    finish: (n: number, value: Completion) => put("finish-" + n, completion.parse(value)),
    rejected: (n: number, reservationHash: string, tokens: z.infer<typeof usage>, ms: number) =>
      put("rejected-" + n, { reservationHash, usage: usage.parse(tokens), ms }),
    step: (n: number, value: Snapshot) => put("step-" + n, value),
    refusal: (number: number, tool: string, code: string) => refusals.push({ number, tool, code }),
    fail: (stage: string) => put("failed", { stage, refusals }),
    seal: () => put("complete", Object.fromEntries(ledger)),
  };
}
export type Capture = ReturnType<typeof reserveCapture>;

export function readOpen(root: string, raw: readonly Episode[]) {
  const episodes = checkedEpisodes(raw);
  const dir = lstatSync(root);
  if (
    !dir.isDirectory() ||
    !modeLacks(dir, 0o077) ||
    !callerOwns(dir) ||
    realpathSync(root) !== root
  )
    throw Error("Expected private capture directory");
  const names = new Set(readdirSync(root));
  function get(name: string, sums?: Record<string, string>): unknown {
    if (!names.delete(name)) throw Error("Incomplete or failed capture");
    const path = join(root, name);
    const s = lstatSync(path);
    if (!s.isFile() || s.nlink !== 1 || s.uid !== dir.uid || !modeLacks(s, 0o077))
      throw Error("Expected private artifact");
    const text = readFileSync(path, "utf8");
    if (sums && hash(text) !== sums[name]) throw Error("Capture changed");
    return JSON.parse(text);
  }
  const sums = z.record(z.string(), z.string()).parse(get("complete"));
  if (names.size !== Object.keys(sums).length) throw Error("Unexpected capture roster");
  const config = header.parse(get("run", sums));
  if ((config.mode === "live") !== (config.model === MODEL) || config.episodes !== hash(episodes))
    throw Error("Episode mismatch");
  const originals = new Map<string, string>();
  const retired = new Set<string>();
  const steps = episodes.map((e, i) => {
    const step = get("step-" + i, sums) as Snapshot;
    if (
      step.at !== e.at ||
      !Array.isArray(step.pages) ||
      !Array.isArray(step.runs) ||
      !Array.isArray(step.documents)
    )
      throw Error("Invalid step");
    for (const r of e.upsert) if (!originals.has(r.id)) originals.set(r.id, "");
    for (const key of e.remove ?? []) retired.add(key);
    for (const d of step.documents) {
      const known = originals.get(d.key);
      if (
        known === undefined ||
        !d.id ||
        (known && d.id !== known) ||
        retired.has(d.key) !== d.removed ||
        (d.removed ? d.version !== null : !d.version)
      )
        throw Error("Original mapping mismatch");
      originals.set(d.key, d.id);
    }
    if (
      originals.size !== step.documents.length ||
      new Set(step.documents.map((d) => d.id)).size !== originals.size
    )
      throw Error("Original inventory mismatch");
    return step;
  });
  const drafts = config.policy
    ? replayDrafts(
        config.policy,
        config.mode === "live",
        episodes,
        (name) => get(name, sums),
        steps,
      )
    : undefined;
  const turns: Turn[] = [];
  const runs = new Map<string, Turn>();
  const requests = new Set<string>();
  for (let n = 1; names.size; n++) {
    if (n > config.maxCalls) throw Error("Call budget exceeded");
    const start = admission.parse(get("start-" + n, sums));
    const finish = completion.parse(get("finish-" + n, sums));
    const last = runs.get(start.runId);
    if (
      start.number !== n ||
      start.episode < (turns.at(-1)?.episode ?? 0) ||
      !steps[start.episode]?.runs.some((r) => r.id === start.runId) ||
      (config.mode === "live" && !drafts) !== (start.guardExit === 0) ||
      (drafts && Object.values(finish.usage).some(Boolean)) ||
      (last && (last.episode !== start.episode || last.tool === null)) ||
      start.round !== (last?.round ?? 0) + 1 ||
      requests.has(start.requestHash) ||
      finish.reservationHash !== hash(start)
    )
      throw Error("Inconsistent turn ledger");
    const turn = { ...start, ...finish };
    requests.add(start.requestHash);
    runs.set(start.runId, turn);
    turns.push(turn);
  }
  for (const [i, e] of episodes.entries()) {
    const observed = [...runs.values()].filter((t) => t.episode === i);
    if (observed.length > (e.maxRuns ?? 100)) throw Error("Run budget exceeded");
    const completed = steps[i].runs;
    if (new Set(completed.map((r) => r.id)).size !== completed.length) throw Error("Duplicate run");
    for (const row of completed) {
      const calls = turns.filter((t) => t.episode === i && t.runId === row.id && t.tool !== null);
      if (
        row.status === "pending" ||
        row.attempts !== 1 ||
        calls.length !== row.tools.length ||
        calls.some((t, j) => row.tools[j].tool !== t.tool)
      )
        throw Error("Unsettled or unmatched gateway run");
    }
  }
  return { ...config, steps, turns, ...(drafts ? { drafts } : {}) };
}
