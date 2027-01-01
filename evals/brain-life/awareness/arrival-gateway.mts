// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import Database from "better-sqlite3";
import { z } from "zod";
import { namedPagesNote } from "@omnesis/gateway/src/brain/knowledge/page-directory.js";
import { captureOwnerOrientation } from "@omnesis/gateway/src/brain/knowledge/owner-orientation.js";
import {
  dialogue,
  responseBudget,
  MODEL,
  type Guard,
  type RunModel,
} from "../dialogue-protocol.mjs";
import { openBridge } from "../dialogue-bridge.mjs";
import { ask } from "../dialogue-gateway.mjs";
import { sourceSearch, verifySearch } from "../rehearsal-search.mjs";
import { readyIndex } from "../open/transfer-roster.mjs";
import { isolate } from "../gateway.mjs";
import { inventory, request } from "./arrival-fixture.mjs";
import { arrivalNow } from "./arrival-story.mjs";
import {
  inspectHighlights,
  highlightMarker,
  neutral,
  openingAnnotations,
  restoreQuestion,
} from "./arrival-opening.mjs";
import { citation, evidence, receipts } from "./arrival-proof.mjs";
import { lifeRoot, sameLifeRoot } from "./matched-overview.mjs";
import { annotationError, annotationErrors } from "./annotation-errors.mjs";

export const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const count = z.number().int().nonnegative();
export const issuedAction = z.enum([
  "answer",
  "fetch_many",
  "search_many",
  "knowledge_recall",
  "knowledge_fetch",
  "annotate_many",
]);
export const receipt = z.strictObject({
  answer: z.string(),
  readings: z.array(evidence),
  accepted: z.array(citation),
  unsupported: count,
  actions: z.array(issuedAction),
  failedTools: count,
  failedAnnotations: count,
  annotationErrors: z.array(annotationError).optional(),
  annotations: z.array(z.string()).default([]),
  chatMs: count,
  toolMs: count,
});
export type Receipt = z.infer<typeof receipt>;
export const round = z.strictObject({
  stamp: z.string(),
  shape: z.string(),
  inputBytes: count,
  highlightBytes: count,
});
export const usage = z.strictObject({
  inputTokens: count,
  outputTokens: count,
  cachedTokens: count,
  ms: count,
});
export const LIMIT = 4;
export const exposure = z.enum(["ready", "missing-overview", "missing-highlights", "mismatch"]);
export type Job = {
  question: string;
  arm: "blank" | "direct" | "originals" | "focused";
  image: Buffer;
  blank: string;
  inventoryHash: string;
  expectedShape?: string;
};
export type Driver = {
  guard?: Guard;
  stop: AbortSignal;
  run: RunModel;
  observe: (state: z.infer<typeof exposure>) => void;
  issue: (action: string) => void;
  begin: (number: number, info: z.infer<typeof round>) => void;
  finish: (number: number, meter: z.infer<typeof usage>) => void;
  phase: (name: string) => void;
};

const instructions = [
  "For this conversation format the final reply as a JSON string containing one object. Use the same format when submitting a reply with citations.",
  'Use {"values":["short value", "..."]} with one plain value per requested detail in order. Give only the requested name, number, colour or yes/no, without commentary.',
  'If you need a choice, use {"ask":"one short question naming the alternatives"}. If neither detail can be established, use {"unknown":true}.',
  "The ordinary evidence and citation requirements still apply.",
].join("\n");

type View = Pick<ReturnType<typeof captureOwnerOrientation>, "overview" | "text">;
/** The direct arm may replace lead rows with opened bodies. Distinguish
 * missing sections from malformed replacements before comparing shapes. */
export function inspectDirectOpening(
  system: string,
  view: View,
  library: Parameters<typeof inspectHighlights>[2],
  candidates: Parameters<typeof inspectHighlights>[3],
  onFailure?: Driver["observe"],
) {
  try {
    return inspectHighlights(system, view, library, candidates);
  } catch (error) {
    onFailure?.(
      !view.overview || !system.includes(view.overview)
        ? "missing-overview"
        : !system.includes(highlightMarker)
          ? "missing-highlights"
          : "mismatch",
    );
    throw error;
  }
}

// Measure the actual first owner prompt before a control replaces its
// highlights. An omitted section must survive even an unbilled restart.
export function observeOpening<T>(
  system: string,
  direct: View,
  observe: Driver["observe"],
  prepare: () => T,
  originalsOnly = false,
): T {
  let state: z.infer<typeof exposure> = "mismatch";
  try {
    if (
      (originalsOnly ? !!direct.overview : !direct.overview) ||
      !system.includes(direct.overview)
    ) {
      state = "missing-overview";
      throw Error(state);
    }
    if (direct.text === direct.overview || !system.includes(direct.text)) {
      state = "missing-highlights";
      throw Error(state);
    }
    const result = prepare();
    state = "ready";
    return result;
  } finally {
    observe(state);
  }
}

// Preserve the actual direct opening. Give both controls its exact same
// directory. A newly displayed route can otherwise change both surfaces.
// Validate the observed prefix and the contents outside the swap separately.
export function materialize(
  system: string,
  direct: View,
  blank: View,
  which: Job["arm"],
  number: number,
  focused: View = direct,
) {
  const position = system.indexOf(direct.text);
  if (
    position < 0 ||
    (direct.overview !== focused.overview && direct.overview !== blank.overview) ||
    !sameLifeRoot(lifeRoot(focused.overview), lifeRoot(blank.overview)) ||
    !focused.text.startsWith(focused.overview) ||
    (which === "originals" ? !!blank.overview : !blank.overview) ||
    !direct.text ||
    ![direct, blank].every((v) => v.text.startsWith(v.overview)) ||
    system.lastIndexOf(direct.overview || direct.text) !== position ||
    number < 1 ||
    number > LIMIT
  )
    throw Error("Missing unique owner context");
  const left = system.slice(0, position) + focused.overview;
  const right = system.slice(position + direct.text.length);
  const shown = which === "blank" ? blank : which === "focused" ? focused : direct;
  const extra = which === "originals" ? "" : shown.text.slice(shown.overview.length);
  if (!right.includes(responseBudget(LIMIT + 1 - number))) throw Error("Missing dialogue budget");
  const tail = right + "\n" + instructions;
  return {
    system: left + extra + tail,
    shape: hash([left, tail]),
    highlightBytes: Buffer.byteLength(extra),
  };
}

const messages = z.array(
  z.object({
    role: z.string(),
    content: z.string().nullable(),
    tool_calls: z.array(z.object({ function: z.object({ name: z.string() }) })).optional(),
  }),
);
const item = z.object({
  kind: z.literal("document"),
  ref: z.object({ documentId: z.string() }),
  document: z.object({
    content: z.string(),
    knowledgeContext: z
      .object({
        verifiedSupport: z.array(z.object({ text: z.string() })).optional(),
      })
      .optional(),
  }),
});
// Preserve which originals came with the opening and which needed a read.
// In either case run a separate corpus search before the citation.
export const script: RunModel = async (system, input, _signal, _schema, citedReplyOffered) => {
  const history = messages.parse(JSON.parse(input));
  const last = history.at(-2)?.tool_calls?.[0]?.function.name;
  const checked = last === "search_many";
  if (checked) verifySearch(JSON.parse(history.at(-1)!.content!));
  const log = checked ? history.slice(0, -2) : history;
  const reply = (next: unknown) => ({
    text: JSON.stringify(next),
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
  });
  const answer = JSON.stringify({ unknown: true });
  if (last === "annotate_many") return reply({ answer });
  const checkedReply = (annotations: { documentId: string; quote: string }[]) => {
    if (!checked) return reply(sourceSearch(log[0]!.content!));
    if (!annotations.length) return reply({ answer });
    return reply({
      tool: "annotate_many",
      arguments: { annotations, ...(citedReplyOffered ? { finalAnswer: answer } : {}) },
    });
  };
  if (log.length === 1) {
    const opened = openingAnnotations(system);
    if (opened.length) return checkedReply(opened);
    const page = system.match(/"ref":"(wiki:w\d+)"/)?.[1] ?? system.match(/"(wiki:w\d+)"/)?.[1];
    const original = system.match(/"source:([0-9a-f-]{36})"/i)?.[1];
    if (!page && !original && log[0]?.content)
      return reply({
        tool: "knowledge_recall",
        arguments: { question: log[0].content.slice(0, 640), limit: 2 },
      });
    if (!page || !original) throw Error("No visible paths");
    return reply({
      tool: "fetch_many",
      arguments: { documents: [{ documentId: page }, { documentId: original }] },
    });
  }
  if (log.length === 3) {
    const { items } = z
      .object({
        kind: z.literal("document.batch"),
        items: z.array(z.union([item, z.object({ kind: z.literal("error") })])).max(2),
      })
      .parse(JSON.parse(log.at(-1)!.content!));
    // The control asks for up to two originals. An empty recall is a clean
    // miss. A failed read is never a quote or a successful empty lookup.
    const recalled = log[1]?.tool_calls?.[0]?.function.name === "knowledge_recall";
    if (recalled && !items.length) return checkedReply([]);
    const reads = items.filter((row) => row.kind === "document");
    if (!reads.length || (!recalled && reads.length !== 2)) throw Error("Missing arrival reads");
    const annotations = reads.map(({ ref, document }) => {
      const support = document.knowledgeContext?.verifiedSupport?.[0];
      const claim = support
        ? z
            .object({ claim: z.string() })
            .parse(
              JSON.parse(
                z.object({ statement: z.string() }).parse(JSON.parse(support.text)).statement,
              ),
            ).claim
        : undefined;
      const quote = (claim ?? document.content.split(" — ")[0]).split(/\s+/).slice(0, 22).join(" ");
      return { documentId: ref.documentId, quote };
    });
    return checkedReply(annotations);
  }
  throw Error("Unexpected arrival rehearsal history");
};

export async function exchange(job: Job, driver: Driver): Promise<Receipt> {
  const env = process.env;
  const home = mkdtempSync(join(tmpdir(), "arrival-home-"));
  process.env = { PATH: env.PATH, LANG: env.LANG, HOME: home, TZ: "UTC" };
  const restore = isolate();
  const { phase, stop } = driver;
  let bridge: Awaited<ReturnType<typeof openBridge>> | undefined;
  try {
    phase("image");
    const original = join(home, "before.db");
    writeFileSync(original, job.image, { flag: "wx", mode: 0o600 });
    const source = new Database(original, { readonly: true, fileMustExist: true });
    const requested = { ...request(job.question), proposeExcerpts: true };
    const state = (() => {
      try {
        const roster = inventory(source, job.arm === "originals");
        const blank = captureOwnerOrientation(source, request(""));
        if (hash(roster.rows) !== job.inventoryHash || hash(blank) !== job.blank)
          throw Error("Changed arrivals");
        // Suggestions normally run alongside the brief. A neutral prompt
        // suppresses both. Restore the very same suggestions in the
        // controls without conferring a read grant for hidden passages.
        const pageNote = namedPagesNote(source, job.question, true);
        return {
          roster,
          blank,
          pageNote,
          direct: captureOwnerOrientation(source, requested),
        };
      } finally {
        source.close();
      }
    })();
    const proof = receipts(state.roster.library);
    const liveQuestion = job.arm === "direct";
    const presented = liveQuestion ? job.question : neutral;
    let number = 0;
    const measured: RunModel = async (system, submitted, signal, schema, citedReplyOffered) => {
      number++;
      phase("context");
      const shown = liveQuestion
        ? inspectDirectOpening(
            system,
            state.direct,
            state.roster.library,
            state.direct.excerpts?.candidates ?? [],
            number === 1 ? driver.observe : undefined,
          )
        : { actual: state.blank, opened: [] };
      const { actual, opened } = shown;
      const prepare = () => {
        const input = liveQuestion
          ? submitted
          : restoreQuestion(submitted, job.question, state.pageNote);
        const prompt = materialize(system, actual, state.blank, job.arm, number, state.direct);
        const history = messages.parse(JSON.parse(input));
        const shape = hash([prompt.shape, history[0], schema]);
        if (number === 1 && job.expectedShape && job.expectedShape !== shape)
          throw Error("Unpaired conversation prompt");
        return { prompt, history, shape, input };
      };
      const { prompt, history, shape, input } =
        number === 1
          ? observeOpening(system, actual, driver.observe, prepare, job.arm === "originals")
          : prepare();
      if (number === 1) proof.opening(opened);
      if (number > 1) {
        const last = history.at(-1);
        if (last?.role !== "tool" || !last.content) throw Error("Missing delivered result");
        proof.model(JSON.parse(last.content));
      }
      phase("reservation");
      signal.throwIfAborted();
      driver.begin(number, {
        shape,
        stamp: hash([prompt.system, input, schema]),
        inputBytes: Buffer.byteLength(prompt.system) + Buffer.byteLength(input),
        highlightBytes: prompt.highlightBytes,
      });
      signal.throwIfAborted();
      phase("model");
      const started = performance.now();
      const result = await driver.run(prompt.system, input, signal, schema, citedReplyOffered);
      const { inputTokens, cachedTokens, outputTokens } = result;
      driver.finish(number, {
        inputTokens,
        cachedTokens,
        outputTokens,
        ms: Math.round(performance.now() - started),
      });
      phase("translation");
      return result;
    };
    const session = dialogue(presented, measured, driver.guard, { limit: LIMIT });
    // Keep the normal dialogue tool roster, including search and correction
    // paths. Multiple reads are allowed and count against the same budget.
    const { documents } = state.roster;
    // The outer transcript reports a generic incomplete response after
    // any bridge error. Preserve the first failing step without content.
    let failedRequest = false;
    bridge = await openBridge({
      ...session,
      complete: async (raw, signal, docs) => {
        if (session.rounds.length >= LIMIT) {
          failedRequest = true;
          phase("limit");
          throw Error("Arrival budget reached");
        }
        if (!docs) throw Error("Missing inventory");
        const translated = await session
          .complete(raw, signal, {
            ...docs,
            checkResult: documents.checkResult,
          })
          .catch((error: unknown) => {
            if (!failedRequest && session.failure && session.failure !== "model")
              phase("request-" + session.failure);
            failedRequest = true;
            throw error;
          });
        const issued = session.rounds.at(-1)?.outcome;
        if (!issued) throw Error("Missing issued action");
        driver.issue(issued);
        return translated;
      },
    });
    const { SyntheticE2EHarness } =
      await import("../../../packages/collector/src/e2e/synth-harness.js");
    const h = new SyntheticE2EHarness({
      gatewayMode: "experimental",
      universe: "e2e-minimal",
      labFeatures: { brain: true, tasks: false, watches: false },
      extraGatewayConfig: {
        brain: { bootstrap: { enabled: false }, mergeAdjudication: { enabled: false } },
        agent: { useBrainKnowledgeMode: "check_stale_claims" },
      },
      extraGatewayEnv: {
        OMNESIS_CHAT_DEBOUNCE_MS: "0",
        TZ: "UTC",
        OMNESIS_BRIEFS_VIRTUAL_CLOCK: "1",
        OMNESIS_BRIEFS_VIRTUAL_CLOCK_INITIAL_MS: String(arrivalNow),
      },
      extraInference: {
        backends: { arrival: bridge.backend },
        assignments: { agent: "arrival/" + MODEL, "background-agent": "missing/parked" },
        allowRemoteInference: false,
      },
    });
    try {
      phase("start");
      writeFileSync(h.getDbPath(), job.image, { flag: "wx", mode: 0o600 });
      await h.start();
      const status = await h.gatewayJson<{
        lab: { brain: boolean; tasks: boolean };
        brain: { active: boolean };
      }>("/status", { signal: stop });
      if (!status.lab.brain || status.lab.tasks || status.brain.active !== false)
        throw Error("Unexpected Lab state");
      phase("drain");
      const drain = await h.stopSyncLoopsAndDrain();
      if (drain.inflight || drain.timedOut) throw Error("Busy fixture");
      const db = new Database(h.getDbPath(), { readonly: true, fileMustExist: true });
      const verify = () => {
        const current = inventory(db, job.arm === "originals");
        if (
          hash(current.rows) !== job.inventoryHash ||
          !isDeepStrictEqual(current.library, state.roster.library) ||
          !isDeepStrictEqual(captureOwnerOrientation(db, requested), state.direct)
        )
          throw Error("Unstable owner fixture");
      };
      try {
        phase("index");
        await readyIndex(h, db, stop);
        phase("inventory");
        verify();
        if (env.HOME) process.env.HOME = env.HOME;
        if (env.CODEX_HOME) process.env.CODEX_HOME = env.CODEX_HOME;
        const checkResult: typeof documents.checkResult = (tool, value, fail, args) => {
          const result = documents.checkResult(tool, value, fail, args);
          // A progress frame lacks the request arguments and is not a read.
          if (args !== undefined) proof.owner(value);
          return result;
        };
        phase("send");
        const { trace, chatMs } = await ask(
          h,
          { ...documents, checkResult },
          presented,
          bridge.arm,
          stop,
          (name) => {
            if (!failedRequest) phase(name);
          },
        );
        phase("delivery");
        const last = session.rounds.at(-1);
        if (
          session.failure ||
          (!session.done &&
            (!last?.citedAnswerHash || last.citedAnswerHash !== hash(trace.answer))) ||
          (last?.outcome === "answer" ? session.rounds.length - 1 : session.rounds.length) !==
            trace.steps.length ||
          !trace.steps.every((step, i) => step.tool === session.rounds[i]?.outcome)
        )
          throw Error("Unconfirmed final answer");
        const { reads, accepted, unsupported, failedAnnotations, annotations } =
          proof.finish(trace);
        if (driver.run === script) {
          if (
            failedAnnotations ||
            unsupported ||
            !trace.steps.some((s) => s.tool === "search_many")
          )
            throw Error("Incomplete dry source check");
          const opening = reads.filter((r) => r.step === 0);
          if (
            opening.length &&
            (trace.steps[0]?.tool !== "search_many" ||
              accepted.length !== opening.length ||
              !opening.every((e) =>
                accepted.some(
                  (a) =>
                    a.step === 0 &&
                    a.acceptedAt === 2 &&
                    a.key === e.key &&
                    a.passage === e.passage,
                ),
              ))
          )
            throw Error("Incomplete dry opening citations");
        }
        return receipt.parse({
          answer: trace.answer,
          readings: reads,
          accepted,
          unsupported,
          failedAnnotations,
          annotationErrors: annotationErrors(trace.steps),
          annotations,
          chatMs,
          toolMs: Math.round(trace.steps.reduce((n, s) => n + s.ms, 0)),
          failedTools: trace.steps.filter((s) => s.errors.length).length,
          actions: session.rounds.map((r) => r.outcome),
        });
      } finally {
        db.close();
      }
    } finally {
      await h.destroy();
    }
  } finally {
    restore();
    process.env = env;
    await bridge?.close();
    rmSync(home, { force: true, recursive: true });
  }
}
