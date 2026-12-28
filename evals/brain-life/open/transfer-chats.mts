// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { candidate } from "../awareness/arrival-candidate.mjs";
import { openBridge } from "../dialogue-bridge.mjs";
import { ask } from "../dialogue-gateway.mjs";
import { dialogue, MAX_ROUNDS, type Guard, type RunModel } from "../dialogue-protocol.mjs";
import {
  captureFingerprint,
  deliveredCitedAnswer,
  failureDetails,
  journal,
  readPrivate,
  write,
  type Result,
} from "../dialogue-run.mjs";
import { hash, readOpen, type Episode } from "./records.mjs";
import { stoppedPhase } from "./transfer-phase.mjs";
import type { Fork } from "./transfer-forks.mjs";
import type { Arm } from "./transfer-roster.mjs";

export const arms = ["raw", "maintained"] as const;
type Writer = ReturnType<typeof readOpen>;
type Mode = Writer["mode"];
const inventory = z.strictObject({
  identity: z.array(
    z.strictObject({
      id: z.string().min(1),
      key: z.string().min(1),
      sourceId: z.string().min(1),
      version: z.string().min(1),
    }),
  ),
  projections: z.number().int().nonnegative(),
  fingerprint: z.string().length(64),
  reader: z.string().regex(/^[0-9a-f]{64}$/),
});

// Cover the proof logic and the entire production reader, including new
// helpers that are not yet listed in the dialogue protocol manifest.
export function readerSignature() {
  const source = (file: string) =>
    readFileSync(join(import.meta.dirname, "../../..", file), "utf8");
  return hash([candidate(), captureFingerprint("open-transfer", source)]);
}

export function questionsAt(n: number, at: string) {
  const fixture = readFileSync(new URL("./transfer-questions.json", import.meta.url), "utf8");
  const prompts = z
    .array(z.array(z.string().trim().min(1)).length(3))
    .length(6)
    .parse(JSON.parse(fixture))[n - 1];
  if (!prompts || new Set(prompts).size !== prompts.length) throw Error("Bad transfer questions");
  return prompts.map((text, i) => ({
    id: "t" + n + "q" + (i + 1),
    kind: "joint" as const,
    question: z
      .string()
      .max(640)
      .parse(
        text +
          "\n\nAnswer as of " +
          at +
          " (UTC). Interpret relative dates from that instant. Please cite the original records with exact quotes.",
      ),
  }));
}

// The gateway can append page hints to the owner's message. The mechanical
// puppet copies its first input into knowledge_recall, whose question has a
// 640-character limit. Give it just the verified owner text for this step.
// Subsequent puppet steps and all live turns see the usual chat transcript.
export function scriptedReader(question: string, run: RunModel): RunModel {
  return (system, input, signal, schema, citedReplyOffered) => {
    const history: unknown[] = JSON.parse(input);
    return run(
      system,
      history.length === 1 ? JSON.stringify([{ role: "user", content: question }]) : input,
      signal,
      schema,
      citedReplyOffered,
    );
  };
}

// Commit to the key without reading answers into the question set. The
// grading process alone decodes this file after both gateways have closed.
function identity(writer: Writer) {
  const step = writer.steps.at(-1)!;
  return {
    writer: hash(writer),
    cutoff: step.at,
    questions: questionsAt(writer.steps.length, step.at),
    key: hash(readFileSync(new URL("./transfer-keys.json", import.meta.url), "utf8")),
  };
}

function openLog(
  root: string,
  plan: ReturnType<typeof identity>,
  arm: Arm,
  mode: Mode | "existing",
) {
  const before = inventory.parse(readPrivate(join(root, arm + ".inventory")));
  return journal(join(root, arm), mode, { arm, before, ...plan }, plan.questions, "open-transfer");
}

// The reader arms live beside the immutable writer. A new judge cannot
// change the pairs, their order, their tool requests, or a reservation.
export function paired(root: string, episodes: Episode[]) {
  const writer = readOpen(join(root, "writer"), episodes);
  const plan = identity(writer);
  const load = (arm: Arm) => {
    const log = openLog(root, plan, arm, "existing");
    if (log.mode !== writer.mode) throw Error("Mixed transfer modes");
    const receipts: unknown[] = [log.identity];
    const names = new Set(readdirSync(join(root, arm)));
    names.delete("dialogue.json");
    for (const { id, kind } of plan.questions) {
      const result = log.captured(id);
      if (
        result.failure ||
        result.kind !== kind ||
        !result.trace ||
        !result.rounds.length ||
        result.rounds.length > MAX_ROUNDS ||
        result.chatMs === undefined ||
        !result.rounds.every(
          (r, i) =>
            r.number === i + 1 &&
            r.started &&
            r.usage &&
            (writer.mode === "live" ? r.guardExit === 0 : r.guardExit === undefined),
        )
      )
        throw Error("Incomplete transfer exchange");
      for (const r of result.rounds) {
        log.verifyMarker(id, r.number);
        const suffix = r.number === 1 ? "attempt" : "round-" + r.number;
        names.delete(id + "." + suffix + ".json");
        receipts.push(readPrivate(log.file(id, suffix)));
      }
      names.delete(id + ".result.json");
      for (const tag of ["grade-dry", "grade-attempt", "grade-result"])
        names.delete(id + "." + tag + ".json");
      receipts.push(result);
    }
    if (names.size) throw Error("Unexpected chat receipt");
    const { reader } = inventory.parse(readPrivate(join(root, arm + ".inventory")));
    return { log, hash: hash(receipts), reader };
  };
  const raw = load("raw"),
    maintained = load("maintained");
  if (
    raw.reader !== maintained.reader ||
    raw.log.report().capture !== maintained.log.report().capture
  )
    throw Error("Mixed reader implementations");
  return {
    writer,
    reader: raw.reader,
    logs: { raw: raw.log, maintained: maintained.log },
    plan,
    seal: hash([plan, raw.hash, maintained.hash]),
  };
}

export function readPair(root: string, episodes: Episode[], mode: Mode) {
  const pair = paired(root, episodes);
  if (pair.writer.mode !== mode || readPrivate(join(root, "complete")) !== pair.seal)
    throw Error("Changed transfer capture");
  return pair;
}

export async function captureChats(
  root: string,
  writer: Writer,
  fork: Fork,
  run: RunModel,
  check: Guard | undefined,
  stop: AbortSignal,
  signature: string,
) {
  if ((writer.mode === "live") !== !!check) throw Error("Unexpected reader mode");
  if (readerSignature() !== signature) throw Error("Reader source drift");
  const plan = identity(writer);
  const order = writer.steps.length % 2 ? arms : [...arms].reverse();
  for (const [i, { id, kind, question }] of plan.questions.entries()) {
    for (const arm of i % 2 ? [...order].reverse() : order) {
      stop.throwIfAborted();
      const start = performance.now();
      let log: ReturnType<typeof journal> | undefined;
      const reader = writer.mode === "dry" ? scriptedReader(question, run) : run;
      const session = dialogue(question, reader, check, {
        reserve: (n) => {
          if (!log) throw Error("Missing reader reservation");
          log.reserve(id, n);
        },
      });
      const bridge = await openBridge(session);
      const record: Result = {
        id,
        kind,
        question,
        mode: writer.mode,
        rounds: session.rounds,
        elapsedMs: 0,
      };
      let phase = "fork";
      try {
        const { h, roster } = await fork(arm, bridge.backend, stop, question);
        phase = "fork-inventory";
        const path = join(root, arm + ".inventory");
        if (readerSignature() !== signature) throw Error("Reader source drift");
        const checkpoint = { ...roster.inventory, reader: signature };
        if (!i) write(path, checkpoint);
        if (hash(readPrivate(path)) !== hash(checkpoint)) throw Error("Reader library drift");
        phase = "fork-journal";
        log = openLog(root, plan, arm, writer.mode);
        phase = "events";
        const { trace, chatMs } = await ask(
          h,
          roster.documents,
          question,
          bridge.arm,
          stop,
          (name) => {
            phase = name;
          },
        );
        phase = "delivery";
        if (session.failure || (!session.done && !deliveredCitedAnswer(session.rounds, trace)))
          throw Error("Missing terminal answer");
        record.trace = trace;
        record.chatMs = chatMs;
      } catch (error) {
        const stopped = stoppedPhase(error);
        if (stopped) phase = stopped;
        // Never print gateway tails, filesystem paths or model data. Dry
        // failures retain only the exception class and local call sites.
        if (writer.mode === "dry" && error instanceof Error) {
          const frames = [
            ...(error.stack ?? "").matchAll(
              /\/(transfer-[a-z]+\.mts|synth-harness\.ts|dialogue-[a-z]+\.mts):(\d+):\d+/gu,
            ),
          ]
            .slice(0, 4)
            .map((m) => m[1] + ":" + m[2]);
          const name =
            /^(?:Error|TypeError|SqliteError|AbortError|TimeoutError|ZodError|RangeError)$/.test(
              error.name,
            )
              ? error.name
              : "unknown";
          process.stderr.write(JSON.stringify({ arm, id, phase, name, frames }) + "\n");
        }
        Object.assign(record, failureDetails(phase, session.failure));
        if (stopped) throw error;
        throw Error("Transfer stopped at " + id + " " + arm + " " + record.failure, {
          cause: error,
        });
      } finally {
        await bridge.close();
        record.elapsedMs = Math.round(performance.now() - start);
        if (log && record.rounds.some((r) => r.started)) log.finish(record);
        process.stderr.write(
          JSON.stringify({
            arm,
            id,
            calls: record.rounds.length,
            chatMs: record.chatMs,
            failure: record.failure,
          }) + "\n",
        );
      }
    }
  }
  if (readerSignature() !== signature) throw Error("Reader source drift");
  if (hash(plan) !== hash(identity(writer))) throw Error("Changed question set");
}
